import io
import json
import sqlite3
import tempfile
import unittest
import wave
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from dataclasses import replace
from pathlib import Path
from threading import Event

import httpx2
from fastapi.testclient import TestClient

from backend.main import create_app
from backend.providers import CloudProviders, ModelConfig
from backend.settings import Settings


class ModelProfileTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name)
        self.settings = Settings(
            data_dir=self.path, admin_username="guide", admin_password="test-only-password", demo_data=False,
            chat=ModelConfig("https://original.example/v1", "original-fixture-key", "original-chat"),
            embedding=ModelConfig("https://original.example/v1", "embedding-fixture-key", "embed-one"),
        )
        self.calls = []
        self.blocked_embedding = None
        client = httpx2.Client(transport=httpx2.MockTransport(self.upstream))
        self.addCleanup(client.close)
        self.cloud = CloudProviders(self.settings.chat, self.settings.embedding, self.settings.asr, self.settings.tts, client=client)
        self.client = self.enterContext(TestClient(create_app(self.settings, self.cloud), base_url="http://127.0.0.1"))
        self.auth = self.login(self.client)
        self.profiles = "/api/v1/admin/providers"
        self.draft = {"base_url": "https://fixture.example/v1", "api_key": "new-fixture-key", "model": "campus-chat"}

    def login(self, client):
        response = client.post("/api/v1/admin/auth/login", json={"username": "guide", "password": "test-only-password"})
        self.assertEqual(response.status_code, 200, response.text)
        return {"Authorization": f"Bearer {response.json()['access_token']}"}

    def upstream(self, request):
        self.calls.append(request)
        if request.url.path == "/v1/models":
            if request.url.host == "no-catalog.example":
                return httpx2.Response(404, json={"error": "no list endpoint"})
            return httpx2.Response(200, json={"data": [{"id": "campus-chat"}, {"id": "campus-chat"}, {"id": "other-chat"}]})
        if request.url.path == "/api/v1/models":
            page = request.url.params["page_no"]
            item = {"model": "qwen-audio-one" if page == "1" else "qwen-audio-two"}
            return httpx2.Response(200, json={"success": True, "output": {"total": 2, "page_size": 1, "models": [item]}})
        if request.url.path == "/v1/embeddings":
            payload = json.loads(request.content)
            texts = payload["input"]
            if self.blocked_embedding and payload["model"] == "embed-one" and any("等待索引" in text for text in texts):
                started, release = self.blocked_embedding
                started.set()
                if not release.wait(timeout=7):
                    raise AssertionError("Timed out waiting to resume the embedding request.")
            return httpx2.Response(200, json={"data": [{"index": i, "embedding": [1, 0]} for i in range(len(texts))]})
        if request.url.path == "/v1/chat/completions":
            messages = json.loads(request.content)["messages"]
            response = {"ok": True} if messages[-1]["content"] == "检查连接" else {"status": "no_answer"}
            return httpx2.Response(200, json={"choices": [{"message": {"content": json.dumps(response)}}]})
        if request.url.path == "/v1/audio/transcriptions":
            return httpx2.Response(200, json={"text": "示例录音"})
        if request.url.path == "/v1/audio/speech":
            data = io.BytesIO()
            with wave.open(data, "wb") as wav:
                wav.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
                wav.writeframes(b"\x00\x20" * 160)
            return httpx2.Response(200, content=data.getvalue())
        return httpx2.Response(404)

    def test_discover_and_test_draft_without_activating_it(self):
        catalog = self.client.post(self.profiles + "/chat/models", headers=self.auth, json={
            "base_url": self.draft["base_url"], "api_key": self.draft["api_key"],
        })
        self.assertEqual(catalog.status_code, 200, catalog.text)
        self.assertEqual(catalog.json(), {"items": [{"id": "campus-chat"}, {"id": "other-chat"}]})
        self.assertEqual(self.calls[-1].headers["Authorization"], "Bearer new-fixture-key")
        check = self.client.post(self.profiles + "/chat/check", headers=self.auth, json=self.draft)
        self.assertEqual(check.json(), {"capability": "chat", "ok": True})
        self.assertEqual(self.calls[-1].url.host, "fixture.example")
        self.assertEqual(json.loads(self.calls[-1].content)["model"], "campus-chat")
        settings = self.client.get(self.profiles, headers=self.auth).json()["providers"][0]
        self.assertEqual(settings["model"], "original-chat")

    def test_save_applies_to_mobile_runtime_and_keeps_secrets_write_only_on_restart(self):
        saved = self.client.put(self.profiles + "/chat", headers=self.auth, json=self.draft | {"revision": 0})
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json()["revision"], 1)
        self.assertNotIn("new-fixture-key", saved.text)
        chat = self.client.post("/api/v1/mobile/chat", json={"message": "这里什么时候开放？"})
        self.assertEqual(chat.json()["status"], "no_answer")
        self.assertEqual(self.calls[-1].headers["Authorization"], "Bearer new-fixture-key")
        with closing(sqlite3.connect(self.path / "tourism.sqlite3")) as database:
            self.assertEqual(database.execute("SELECT COUNT(*) FROM model_profiles").fetchone()[0], 1)
            self.assertNotIn("new-fixture-key", "\n".join(database.iterdump()))
        with TestClient(create_app(self.settings, self.cloud), base_url="http://127.0.0.1") as restarted:
            auth = self.login(restarted)
            status = restarted.get(self.profiles, headers=auth)
            self.assertNotIn("new-fixture-key", status.text)
            self.assertEqual(status.json()["providers"][0]["model"], "campus-chat")
            self.assertEqual(restarted.post(self.profiles + "/chat/check", headers=auth).json()["ok"], True)
            self.assertEqual(self.calls[-1].headers["Authorization"], "Bearer new-fixture-key")

    def test_another_origin_cannot_reuse_a_saved_key_and_anonymous_requests_cannot_probe(self):
        for path, method, payload in (
            ("/chat/models", "POST", {"base_url": "https://different.example/v1"}),
            ("/chat/check", "POST", {"base_url": "https://different.example/v1", "model": "new"}),
            ("/chat", "PUT", {"base_url": "https://different.example/v1", "model": "new", "revision": 0}),
        ):
            denied = self.client.request(method, self.profiles + path, json=payload)
            self.assertEqual(denied.status_code, 401)
            result = self.client.request(method, self.profiles + path, headers=self.auth, json=payload)
            self.assertEqual(result.status_code, 422, result.text)
            self.assertEqual(result.json()["code"], "PROVIDER_KEY_REQUIRED")
        self.assertFalse(self.calls)

    def test_edit_conflicts_are_reported_and_changing_embedding_model_marks_index_stale(self):
        document = self.client.post("/api/v1/admin/knowledge/documents", headers=self.auth, json={"title": "时间", "body": "早上九点开放。"})
        self.assertEqual(document.status_code, 201)
        self.assertEqual(self.client.get(self.profiles, headers=self.auth).json()["index"]["state"], "ready")
        payload = {"base_url": "https://original.example/v1/", "model": "embed-two", "revision": 0}
        result = self.client.put(self.profiles + "/embedding", headers=self.auth, json=payload)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(self.client.get(self.profiles, headers=self.auth).json()["index"]["state"], "requires_reindex")
        stale = self.client.put(self.profiles + "/embedding", headers=self.auth, json=payload | {"model": "stale"})
        self.assertEqual(stale.status_code, 409, stale.text)
        rebuilt = self.client.post("/api/v1/admin/knowledge/reindex", headers=self.auth)
        self.assertEqual(rebuilt.json()["indexed"], 1)
        self.assertEqual(json.loads(self.calls[-1].content)["model"], "embed-two")
        self.assertEqual(self.client.get(self.profiles, headers=self.auth).json()["index"]["state"], "ready")

    def test_bailian_catalog_uses_its_native_endpoint_and_follows_pages(self):
        response = self.client.post(self.profiles + "/tts/models", headers=self.auth, json={
            "base_url": "https://workspace.cn-beijing.maas.aliyuncs.com/api/v1", "api_key": "tts-fixture-key",
        })
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["items"], [{"id": "qwen-audio-one"}, {"id": "qwen-audio-two"}])
        self.assertEqual([req.url.params["page_no"] for req in self.calls], ["1", "2"])

    def test_gateway_without_catalog_reports_that_manual_entry_is_available(self):
        response = self.client.post(self.profiles + "/chat/models", headers=self.auth, json={
            "base_url": "https://no-catalog.example/v1", "api_key": "catalog-fixture-key",
        })
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json()["code"], "MODEL_LIST_UNAVAILABLE")

    def test_new_keys_are_not_accepted_over_plain_http_from_a_lan_address(self):
        response = self.client.post("http://192.0.2.4" + self.profiles + "/chat/check", headers=self.auth, json=self.draft)
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()["code"], "PROVIDER_SECURE_TRANSPORT_REQUIRED")
        self.assertFalse(self.calls)

    def test_connection_check_before_model_selection_uses_catalog(self):
        response = self.client.post(self.profiles + "/chat/check", headers=self.auth, json={
            "base_url": self.draft["base_url"], "api_key": self.draft["api_key"], "model": "",
        })
        self.assertEqual(response.json(), {"capability": "chat", "ok": True, "mode": "catalog"})
        self.assertEqual(self.calls[-1].method, "GET")
        self.assertEqual(self.calls[-1].url.path, "/v1/models")

    def test_old_vector_write_cannot_invalidate_a_rebuilt_index(self):
        created = self.client.post("/api/v1/admin/knowledge/documents", headers=self.auth, json={"title": "时间", "body": "九点开放。"})
        self.assertEqual(created.status_code, 201, created.text)
        document = created.json()
        url = "/api/v1/admin/knowledge/documents/" + document["id"]
        started, release = Event(), Event()
        self.blocked_embedding = started, release
        with ThreadPoolExecutor(1) as pool:
            pending = pool.submit(self.client.put, url, headers=self.auth, json={
                "title": "时间", "body": "等待索引的修改。", "revision": document["revision"],
            })
            try:
                self.assertTrue(started.wait(timeout=4))
                switched = self.client.put(self.profiles + "/embedding", headers=self.auth, json={
                    "base_url": self.settings.embedding.base_url, "model": "embed-two", "revision": 0,
                })
                self.assertEqual(switched.status_code, 200, switched.text)
                self.assertEqual(self.client.post("/api/v1/admin/knowledge/reindex", headers=self.auth).json(), {"indexed": 1})
            finally:
                release.set()
            result = pending.result(timeout=5)
        self.assertEqual(result.status_code, 409, result.text)
        self.assertEqual(result.json()["code"], "EMBEDDING_CONFIG_CHANGED")
        self.assertEqual(self.client.get(self.profiles, headers=self.auth).json()["index"]["state"], "ready")
        self.assertEqual(self.client.get(url, headers=self.auth).json()["body"], "九点开放。")

    def test_draft_keys_require_https_for_remote_gateways(self):
        insecure = self.draft | {"base_url": "http://fixture.example/v1"}
        response = self.client.post(self.profiles + "/chat/models", headers=self.auth, json=insecure)
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["code"], "PROVIDER_HTTPS_REQUIRED")
        self.assertFalse(self.calls)
        local = self.client.post(self.profiles + "/chat/models", headers=self.auth,
                                 json=insecure | {"base_url": "http://127.0.0.1:9000/v1"})
        self.assertEqual(local.status_code, 200, local.text)

    def test_same_address_can_reuse_key_with_normalized_hostname(self):
        settings = replace(self.settings, chat=replace(self.settings.chat, base_url="https://Original.Example/v1/"))
        with TestClient(create_app(settings, self.cloud), base_url="http://127.0.0.1") as client:
            response = client.post(self.profiles + "/chat/models", headers=self.login(client), json={
                "base_url": "https://original.example/v1",
            })
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.calls[-1].headers["Authorization"], "Bearer original-fixture-key")

    def test_speech_projects_save_protocol_and_voice_to_the_active_services(self):
        for capability, model in (("asr", "campus-asr"), ("tts", "campus-tts")):
            draft = self.draft | {"model": model, "revision": 0, "protocol": "openai_audio"}
            if capability == "tts":
                draft["voice"] = "alloy"
            result = self.client.put(self.profiles + f"/{capability}", headers=self.auth, json=draft)
            self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(self.client.post(self.profiles + "/asr/check", headers=self.auth).json()["ok"], True)
        self.assertEqual(self.calls[-1].url.path, "/v1/audio/transcriptions")
        self.assertIn(b"campus-asr", self.calls[-1].content)
        audio = self.client.post("/api/v1/mobile/speech/synthesize", json={"text": "欢迎来校园"})
        self.assertEqual(audio.headers["content-type"], "audio/wav")
        self.assertTrue(audio.content.startswith(b"RIFF"))
        self.assertEqual(self.calls[-1].url.path, "/v1/audio/speech")
        body = json.loads(self.calls[-1].content)
        self.assertEqual((body["model"], body["voice"]), ("campus-tts", "alloy"))
