import io
import json
import unittest
import wave

import httpx2

from backend.providers import CloudProviders, ModelConfig, ProviderError


def models(handler, asr="dashscope_chat", tts="dashscope_tts"):
    def config(protocol=""):
        return ModelConfig(
            "https://provider.test/v1/", "secret-test", "my-model", protocol, "my-voice"
        )

    return CloudProviders(
        config(),
        config(),
        config(asr),
        config(tts),
        client=httpx2.Client(transport=httpx2.MockTransport(handler)),
    )


def message(value):
    return {"choices": [{"message": {"content": value}}]}


def wav():
    buf = io.BytesIO()
    with wave.open(buf, "wb") as f:
        f.setparams((1, 2, 24000, 0, "NONE", "not compressed"))
        f.writeframes(b"\x00\x20" * 500)
    return buf.getvalue()


class ProviderTests(unittest.TestCase):
    def test_configuration(self):
        config = ModelConfig("https://example.test", "hidden-key", "test")
        self.assertTrue(config.configured)
        self.assertNotIn("hidden-key", repr(config))
        self.assertFalse(ModelConfig().configured)
        with self.assertRaises(ProviderError) as ctx:
            CloudProviders(*(ModelConfig() for _ in range(4))).complete("sys", "hello")
        self.assertEqual((ctx.exception.capability, ctx.exception.kind), ("chat", "configuration"))

    def test_chat_and_ordered_embeddings(self):
        def handle(r):
            body = json.loads(r.content)
            self.assertEqual(r.headers["authorization"], "Bearer secret-test")
            self.assertEqual(body["model"], "my-model")
            if r.url.path == "/v1/chat/completions":
                self.assertEqual(body["response_format"], {"type": "json_object"})
                self.assertEqual(
                    body["messages"],
                    [{"role": "system", "content": "sys"}, {"role": "user", "content": "visitor"}],
                )
                return httpx2.Response(200, json=message('{"answer":"ok"}'))
            self.assertEqual(r.url.path, "/v1/embeddings")
            self.assertEqual(body["input"], ["a", "b"])
            return httpx2.Response(
                200,
                json={
                    "data": [{"index": 1, "embedding": [3, 4]}, {"index": 0, "embedding": [1, 2]}]
                },
            )

        service = models(handle)
        self.assertEqual(service.complete("sys", "visitor"), {"answer": "ok"})
        self.assertEqual(service.embed(["a", "b"]), [[1, 2], [3, 4]])

    def test_bad_provider_payloads(self):
        for rows in [
            [],
            [{"index": 1, "embedding": [1]}],
            [{"index": 0, "embedding": [0]}],
            [{"index": 0, "embedding": [True]}],
            [{"index": 0, "embedding": ["inf"]}],
        ]:
            with self.subTest(rows=rows), self.assertRaises(ProviderError) as ctx:
                models(lambda _: httpx2.Response(200, json={"data": rows})).embed(["a"])
            self.assertEqual(ctx.exception.kind, "invalid_response")
        for content in ["not-json", "[]", 123]:
            with self.assertRaises(ProviderError) as ctx:
                models(lambda _: httpx2.Response(200, json=message(content))).complete(
                    "sys", "input"
                )
            self.assertEqual(ctx.exception.kind, "invalid_response")

    def test_safe_http_failures(self):
        for status, kind in [
            (403, "auth"),
            (429, "rate_limit"),
            (500, "unavailable"),
            (400, "configuration"),
        ]:
            with self.assertRaises(ProviderError) as ctx:
                models(lambda _: httpx2.Response(status, text="private")).complete("sys", "input")
            self.assertEqual(ctx.exception.kind, kind)
            self.assertNotIn("private", str(ctx.exception))

        def fail(_):
            raise httpx2.ReadTimeout("private")

        with self.assertRaises(ProviderError) as ctx:
            models(fail).embed(["a"])
        self.assertEqual(ctx.exception.kind, "timeout")

    def test_asr_both_protocols(self):
        def handle(r):
            if r.url.path.endswith("/audio/transcriptions"):
                self.assertIn(b'name="file"', r.content)
                self.assertIn(b"my-model", r.content)
                return httpx2.Response(200, json={"text": " transcript "})
            self.assertEqual(r.url.path, "/v1/chat/completions")
            part = json.loads(r.content)["messages"][-1]["content"][0]
            self.assertEqual(
                part, {"type": "input_audio", "input_audio": {"data": "data:audio/wav;base64,YWJj"}}
            )
            return httpx2.Response(200, json=message(" transcript "))

        for protocol in ["openai_audio", "dashscope_chat"]:
            self.assertEqual(models(handle, asr=protocol).transcribe(b"abc"), "transcript")

    def test_tts_both_protocols(self):
        audio = wav()

        def handle(r):
            if r.method == "GET":
                self.assertEqual(r.url.host, "result.oss-cn-beijing.aliyuncs.com")
                self.assertNotIn("authorization", r.headers)
                return httpx2.Response(200, content=audio)
            body = json.loads(r.content)
            if r.url.path.endswith("/audio/speech"):
                self.assertEqual(
                    body,
                    {
                        "model": "my-model",
                        "input": "hello",
                        "voice": "my-voice",
                        "response_format": "wav",
                    },
                )
                return httpx2.Response(200, content=audio)
            self.assertEqual(r.url.path, "/v1/services/audio/tts/SpeechSynthesizer")
            self.assertEqual(
                body,
                {
                    "model": "my-model",
                    "input": {
                        "text": "hello",
                        "voice": "my-voice",
                        "format": "wav",
                        "sample_rate": 24000,
                    },
                },
            )
            return httpx2.Response(
                200,
                json={
                    "output": {
                        "audio": {
                            "url": "https://result.oss-cn-beijing.aliyuncs.com/a.wav",
                            "data": "",
                        }
                    }
                },
            )

        for protocol in ["openai_audio", "dashscope_tts"]:
            self.assertEqual(models(handle, tts=protocol).synthesize("hello"), audio)

    def test_truncated_wav(self):
        with self.assertRaises(ProviderError) as ctx:
            models(
                lambda _: httpx2.Response(200, content=wav()[:-20]), tts="openai_audio"
            ).synthesize("hi")
        self.assertEqual(ctx.exception.kind, "invalid_response")

    def test_streamed_wav_has_usable_final_header(self):
        for riff_size, data_size in ((0xFFFFFFFF, 0xFFFFFFFF), (0x7FFFFFBF, 0x7FFFFF9B)):
            with self.subTest(riff_size=riff_size):
                source = bytearray(wav())
                source[4:8] = riff_size.to_bytes(4, "little")
                source[40:44] = data_size.to_bytes(4, "little")
                result = models(
                    lambda _: httpx2.Response(200, content=bytes(source)), tts="openai_audio"
                ).synthesize("hi")
                self.assertEqual(result, wav())

    def test_reject_tts_url_outside_provider(self):
        def handle(r):
            self.assertEqual(r.method, "POST")
            return httpx2.Response(
                200, json={"output": {"audio": {"url": "https://other.test/x.wav"}}}
            )

        with self.assertRaises(ProviderError) as ctx:
            models(handle).synthesize("hey")
        self.assertEqual(ctx.exception.kind, "invalid_response")

    def test_embedding_batches_dimensions_and_finite_values(self):
        sizes = []

        def handle(r):
            texts = json.loads(r.content)["input"]
            sizes.append(len(texts))
            return httpx2.Response(
                200, json={"data": [{"index": i, "embedding": [1.0]} for i in range(len(texts))]}
            )

        self.assertEqual(len(models(handle).embed(["x"] * 23)), 23)
        self.assertEqual(sizes, [10, 10, 3])
        for bad in [
            b'{"data":[{"index":0,"embedding":[NaN]}]}',
            b'{"data":[{"index":0,"embedding":[1e9999]}]}',
        ]:
            with self.assertRaises(ProviderError):
                models(lambda _: httpx2.Response(200, content=bad)).embed(["a"])

    def test_overlarge_chat_response(self):
        with self.assertRaises(ProviderError) as ctx:
            models(lambda _: httpx2.Response(200, content=b" " * (2 * 1024**2) + b"{}")).complete(
                "x", "y"
            )
        self.assertEqual(ctx.exception.kind, "invalid_response")
