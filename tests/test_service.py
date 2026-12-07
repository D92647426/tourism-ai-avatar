import io
import json
import math
import shutil
import tempfile
import unittest
import wave
from dataclasses import replace
from pathlib import Path
from threading import Event

from fastapi.testclient import TestClient

from backend.main import create_app
from backend.providers import ModelConfig, ProviderError
from backend.settings import Settings


class FakeCloud:
    def __init__(self):
        self.fail_embedding = False
        self.fail_tts = False
        self.citations = None
        self.spoken = []
        self.last_question = None
        self.reply_override = None

    def embed(self, texts):
        if self.fail_embedding:
            raise ProviderError("embedding", "unavailable")
        return [[1.0, 0.0] if "展亭" in text or "步道" in text else [0.0, 1.0] for text in texts]

    def complete(self, system, user):
        if user == "检查连接":
            return {"ok": True}
        request = json.loads(user)
        self.last_question = request
        question = request["question"]
        if "排序" in question:
            return {"status": "out_of_scope"}
        if not request["evidence"]:
            return {"status": "no_answer"}
        return {
            "status": "answered",
            "reply": self.reply_override if self.reply_override is not None else request["evidence"][0]["text"],
            "cited_chunk_ids": self.citations if self.citations is not None else [request["evidence"][0]["id"]],
        }

    def transcribe(self, wav):
        return "从展亭怎么去花园？"

    def synthesize(self, text):
        if self.fail_tts:
            raise ProviderError("tts", "unavailable")
        self.spoken.append(text)
        return sound_wave()


def sound_wave():
    stream = io.BytesIO()
    with wave.open(stream, "wb") as writer:
        writer.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        frames = b"".join(int(4000 * math.sin(i / 8)).to_bytes(2, "little", signed=True) for i in range(3200))
        writer.writeframes(frames)
    return stream.getvalue()


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.cloud = FakeCloud()
        config = ModelConfig(base_url="https://model.example.invalid/v1", api_key="test-only", model="test-model")
        self.settings = Settings(
            data_dir=Path(self.directory.name), admin_username="guide", admin_password="test-only-password",
            chat=config, embedding=config, asr=config, tts=config, demo_data=False,
        )
        self.client = TestClient(create_app(self.settings, self.cloud))
        self.enterContext(self.client)
        login = self.client.post("/api/v1/admin/auth/login", json={"username": "guide", "password": "test-only-password"})
        self.assertEqual(login.status_code, 200, login.text)
        self.auth = {"Authorization": f"Bearer {login.json()['access_token']}"}
        self.admin = "/api/v1/admin"
        self.mobile = "/api/v1/mobile"
        self.point = {
            "name": "示例展亭", "latitude": 39.8754, "longitude": 116.4753,
            "coordinate_system": "WGS84", "radius_m": 80, "priority": 0,
        }

    def create_point(self, **overrides):
        data = self.point | overrides
        response = self.client.post(self.admin + "/points", headers=self.auth, json=data)
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()["id"]

    def set_published(self, point_id, published, **overrides):
        path = self.admin + "/points/" + point_id
        revision = self.client.get(path, headers=self.auth).json()["revision"]
        return self.client.put(path, headers=self.auth, json=self.point | overrides | {"published": published, "revision": revision})

    def write_narration(self, point_id, text):
        path = self.admin + "/points/" + point_id
        revision = self.client.get(path, headers=self.auth).json()["revision"]
        response = self.client.put(
            path + "/narration", headers=self.auth,
            json={"title": "展亭讲解", "text": text, "motion": "speak", "revision": revision},
        )
        self.assertEqual(response.status_code, 200, response.text)

    def location(self, accuracy=10, **overrides):
        location = {field: self.point[field] for field in ("latitude", "longitude", "coordinate_system")}
        return self.client.post(self.mobile + "/geofences/match", json=location | {"accuracy_m": accuracy} | overrides)

    def write_document(self, **overrides):
        response = self.client.post(self.admin + "/knowledge/documents", headers=self.auth, json={
            "title": "示例路线", "body": "从展亭沿右侧步道可以到达花园。", **overrides,
        })
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def ask(self, message, **kwargs):
        return self.client.post(self.mobile + "/chat", json={"message": message, **kwargs})

    def test_public_point_lifecycle_and_live_narration(self):
        point = self.create_point()
        self.assertEqual(self.client.get(self.mobile + "/points").json(), {"items": []})
        self.assertEqual(self.location().json(), {"status": "outside", "point_id": None})
        self.assertEqual(self.set_published(point, True).status_code, 422)
        self.write_narration(point, "欢迎来到展亭。")
        self.assertEqual(self.set_published(point, True).status_code, 200)
        self.assertEqual(self.client.get(self.mobile + "/points").json(), {"items": [{"id": point, "name": "示例展亭"}]})
        self.assertEqual(self.location(50).json(), {"status": "matched", "point_id": point})
        self.assertEqual(self.location(51).json(), {"status": "inaccurate", "point_id": None})
        self.assertEqual(self.location(latitude=39.9).json(), {"status": "outside", "point_id": None})
        self.assertEqual(self.location(coordinate_system="GCJ02").json()["code"], "INVALID_REQUEST")
        narration = self.client.get(self.mobile + f"/points/{point}/narration").json()
        self.assertEqual(narration["text"], "欢迎来到展亭。")
        self.assertEqual(narration["motion"], "speak")
        audio = self.client.get(narration["audio_url"])
        self.assertEqual(audio.headers["content-type"], "audio/wav")
        self.assertTrue(audio.content.startswith(b"RIFF"))
        self.write_narration(point, "讲解已经更新。")
        self.assertEqual(self.client.get(narration["audio_url"]).status_code, 200)
        self.assertEqual(self.cloud.spoken[-1], "讲解已经更新。")
        self.assertEqual(self.set_published(point, False).status_code, 200)
        self.assertEqual(self.client.get(narration["audio_url"]).status_code, 404)
        self.assertEqual(self.ask("从展亭怎么去花园？", point_id=point).status_code, 404)

    def test_overlap_uses_priority_then_distance_then_id(self):
        near = self.create_point()
        other = self.create_point()
        far = self.create_point(latitude=self.point["latitude"] + 0.0002)
        for point in (near, other, far):
            self.write_narration(point, "示例文稿")
        self.set_published(near, True)
        self.set_published(other, True)
        far_latitude = self.point["latitude"] + 0.0002
        self.set_published(far, True, latitude=far_latitude)
        self.assertEqual(self.location().json()["point_id"], min(near, other))
        self.set_published(far, True, latitude=far_latitude, priority=1)
        self.assertEqual(self.location().json()["point_id"], far)

    def test_an_old_editor_cannot_republish_a_point_or_overwrite_new_narration(self):
        point = self.create_point()
        self.write_narration(point, "第一版讲解。")
        self.assertEqual(self.set_published(point, True).status_code, 200)
        path = self.admin + "/points/" + point
        snapshot = self.client.get(path, headers=self.auth).json()
        stale_revision = snapshot["revision"]
        self.assertEqual(self.set_published(point, False).status_code, 200)
        stale_update = self.client.put(path, headers=self.auth, json=self.point | {
            "published": True, "radius_m": 100, "revision": stale_revision,
        })
        self.assertEqual(stale_update.status_code, 409, stale_update.text)
        self.assertEqual(self.location().json()["status"], "outside")
        stale_text = self.client.put(path + "/narration", headers=self.auth, json={
            "title": "旧窗口", "text": "旧窗口不应覆盖当前稿。", "revision": stale_revision,
        })
        self.assertEqual(stale_text.status_code, 409, stale_text.text)
        self.assertEqual(self.client.get(path, headers=self.auth).json()["narration"]["text"], "第一版讲解。")

    def test_admin_requires_login_and_revokes_session(self):
        unauthorized = self.client.get(self.admin + "/points")
        self.assertEqual(unauthorized.status_code, 401)
        bad_login = self.client.post(self.admin + "/auth/login", json={"username": "guide", "password": "wrong"})
        self.assertEqual(bad_login.status_code, 401)
        self.assertNotIn("wrong", bad_login.text)
        self.assertEqual(self.client.delete(self.admin + "/auth/session", headers=self.auth).status_code, 204)
        self.assertEqual(self.client.get(self.admin + "/points", headers=self.auth).status_code, 401)

    def test_rag_returns_only_real_sources_and_refuses_unrelated_questions(self):
        document = self.write_document()
        answer = self.ask("从展亭怎么去花园？").json()
        self.assertEqual(answer["status"], "answered")
        self.assertEqual(answer["sources"], [{
            "document_id": document["id"], "title": "示例路线", "excerpt": document["body"],
        }])
        self.assertEqual(self.ask("这里有寄存柜吗？").json()["status"], "no_answer")
        unrelated = self.ask("怎么写快速排序？")
        self.assertEqual(unrelated.status_code, 200)
        self.assertEqual(unrelated.json()["status"], "out_of_scope")
        self.assertEqual(unrelated.json()["sources"], [])
        self.cloud.citations = ["made-up-id"]
        self.assertEqual(self.ask("从展亭怎么去花园？").json()["status"], "no_answer")

    def test_voice_question_gets_current_point_and_only_answers_with_source_text(self):
        point = self.create_point()
        self.write_narration(point, "欢迎来到示例展亭。")
        self.assertEqual(self.set_published(point, True).status_code, 200)
        self.write_document(body="从示例展亭出发，沿右侧步道可以到达花园。", point_ids=[point])
        answer = self.ask("从市立展亭怎么去花园？", point_id=point).json()
        self.assertEqual(answer["status"], "answered")
        self.assertEqual(self.cloud.last_question.get("current_point"), "示例展亭")
        self.assertEqual(answer["reply"], "从示例展亭出发，沿右侧步道可以到达花园。")

    def test_rag_rejects_model_claims_missing_from_the_cited_passage(self):
        self.write_document()
        self.cloud.reply_override = "从市立展亭出发，走免费接驳车即可到达花园。"
        answer = self.ask("从展亭怎么去花园？").json()
        self.assertEqual(answer["status"], "no_answer")
        self.assertEqual(answer["sources"], [])

    def test_document_replacement_is_atomic_and_deletion_updates_retrieval(self):
        document = self.write_document()
        path = self.admin + "/knowledge/documents/" + document["id"]
        updated = {"title": document["title"], "body": "从展亭沿新步道去花园。", "revision": document["revision"]}
        self.cloud.fail_embedding = True
        failure = self.client.put(path, headers=self.auth, json=updated)
        self.assertEqual(failure.status_code, 503, failure.text)
        self.assertEqual(self.client.get(path, headers=self.auth).json()["body"], document["body"])
        self.cloud.fail_embedding = False
        good = self.client.put(path, headers=self.auth, json=updated)
        self.assertEqual(good.status_code, 200, good.text)
        self.assertEqual(self.ask("从展亭怎么去花园？").json()["sources"][0]["excerpt"], updated["body"])
        self.assertEqual(self.client.put(path, headers=self.auth, json=updated).status_code, 409)
        self.assertEqual(self.client.delete(path, headers=self.auth).status_code, 204)
        self.assertEqual(self.ask("从展亭怎么去花园？").json()["status"], "no_answer")

    def test_restarting_preserves_admin_changes_and_index(self):
        self.write_document()
        with TestClient(create_app(self.settings, self.cloud)) as restarted:
            response = restarted.post(self.mobile + "/chat", json={"message": "从展亭怎么去花园？"})
        self.assertEqual(response.json()["status"], "answered")

    def test_synthesis_errors_keep_text_endpoint_independent(self):
        self.write_document()
        self.cloud.fail_tts = True
        answer = self.ask("从展亭怎么去花园？")
        self.assertEqual(answer.json()["status"], "answered")
        synthesis = self.client.post(self.mobile + "/speech/synthesize", json={"text": answer.json()["reply"]})
        self.assertEqual(synthesis.status_code, 503)
        self.assertEqual(synthesis.json()["code"], "SPEECH_UNAVAILABLE")

    @unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg is needed for the recording integration test")
    def test_uploaded_recording_completes_the_voice_rag_flow(self):
        self.write_document()
        transcription = self.client.post(
            self.mobile + "/speech/transcriptions", files={"file": ("voice.wav", sound_wave(), "audio/wav")},
        )
        self.assertEqual(transcription.json(), {"text": "从展亭怎么去花园？"})
        answer = self.ask(transcription.json()["text"]).json()
        self.assertEqual(answer["status"], "answered")
        audio = self.client.post(self.mobile + "/speech/synthesize", json={"text": answer["reply"]})
        self.assertEqual(audio.headers["content-type"], "audio/wav")
        self.assertTrue(audio.content.startswith(b"RIFF"))

    def test_transcription_rejects_bad_upload_and_streams_a_size_limit(self):
        path = self.mobile + "/speech/transcriptions"
        self.assertEqual(self.client.post(path, json={}).status_code, 415)
        missing = self.client.post(path, files={"wrong": ("voice.wav", sound_wave(), "audio/wav")})
        self.assertEqual(missing.json()["code"], "INVALID_REQUEST")
        oversized = self.client.post(path, files={"file": ("huge.wav", b"0" * (10 * 1024**2 + 1), "audio/wav")})
        self.assertEqual(oversized.status_code, 413, oversized.text)
        self.assertEqual(oversized.json()["code"], "AUDIO_TOO_LARGE")

    def test_provider_status_does_not_expose_credentials(self):
        response = self.client.get(self.admin + "/providers", headers=self.auth)
        self.assertEqual(response.status_code, 200)
        self.assertEqual({item["name"] for item in response.json()["providers"]}, {"chat", "embedding", "asr", "tts"})
        self.assertNotIn("test-only", response.text)
        self.assertTrue(self.client.post(self.admin + "/providers/chat/check", headers=self.auth).json()["ok"])

    def test_slow_bootstrap_does_not_hold_health_and_reindex_is_not_duplicated(self):
        started, finished, release = Event(), Event(), Event()

        class SlowCloud(FakeCloud):
            def embed(self, texts):
                started.set()
                try:
                    if not release.wait(timeout=2):
                        raise ProviderError("embedding", "timeout")
                    return super().embed(texts)
                finally:
                    finished.set()

        with tempfile.TemporaryDirectory() as data_dir:
            settings = replace(self.settings, data_dir=Path(data_dir), demo_data=True)
            with TestClient(create_app(settings, SlowCloud())) as client:
                try:
                    self.assertTrue(started.wait(timeout=1))
                    self.assertFalse(finished.is_set(), "startup waited for remote indexing")
                    self.assertEqual(client.get("/healthz").status_code, 200)
                    login = client.post(self.admin + "/auth/login", json={"username": "guide", "password": "test-only-password"})
                    auth = {"Authorization": f"Bearer {login.json()['access_token']}"}
                    status = client.get(self.admin + "/providers", headers=auth).json()["index"]
                    self.assertEqual(status["state"], "indexing")
                    retry = client.post(self.admin + "/knowledge/reindex", headers=auth)
                    self.assertEqual(retry.status_code, 409)
                    self.assertEqual(retry.json()["code"], "INDEX_IN_PROGRESS")
                finally:
                    release.set()
            with TestClient(create_app(replace(settings, demo_data=False), FakeCloud())) as restarted:
                self.assertEqual(restarted.post(self.mobile + "/chat", json={"message": "从展亭怎么去花园？"}).json()["status"], "answered")
