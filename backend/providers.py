import base64
import io
import json
import logging
import math
import struct
import wave
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit, urlunsplit

import httpx2

_JSON_LIMIT = 2 * 1024**2
_WAV_LIMIT = 32 * 1024**2
_TIMEOUT = httpx2.Timeout(45.0, connect=5.0, pool=5.0)
_BAILIAN_CAPABILITIES = {"chat": "TG", "embedding": "TR", "asr": "ASR", "tts": "TTS"}
# Some speech providers use streaming sizes even for a completed download.
_WAV_PLACEHOLDER_SIZES = {0xFFFFFFFF: 0xFFFFFFFF, 0x7FFFFFBF: 0x7FFFFF9B}


def _omit_signed_url_log(record: logging.LogRecord) -> bool:
    # httpx2 logs full request URLs at INFO, including temporary OSS signatures.
    args = record.args
    return not (
        isinstance(args, tuple)
        and len(args) >= 2
        and isinstance(args[1], httpx2.URL)
        and args[1].query
    )


logging.getLogger("httpx2").addFilter(_omit_signed_url_log)


@dataclass(frozen=True)
class ModelConfig:
    base_url: str = ""
    api_key: str = field(default="", repr=False)
    model: str = ""
    protocol: str = ""
    voice: str = ""

    @property
    def configured(self) -> bool:
        return all(x.strip() for x in (self.base_url, self.api_key, self.model))


class ProviderError(Exception):
    def __init__(self, capability: str, kind: str, status: int | None = None):
        super().__init__(f"{capability}: {kind}")
        self.capability = capability
        self.kind = kind
        self.status = status


def normalize_base_url(value: str) -> str:
    value = value.strip()
    if any(character.isspace() or ord(character) < 32 or character in "\\?#" for character in value):
        raise ValueError("invalid base URL")
    base = urlsplit(value)
    if base.scheme not in ("http", "https") or not base.hostname or base.username is not None or base.port == 0:
        raise ValueError("invalid base URL")
    return urlunsplit((base.scheme, base.netloc.lower(), base.path.rstrip("/"), "", ""))


def _model_ids(rows: Any, capability: str, field: str) -> list[str]:
    if not isinstance(rows, list):
        raise ProviderError(capability, "invalid_response")
    values = [row.get(field) for row in rows if isinstance(row, dict)]
    ids = [value for value in values if isinstance(value, str) and value.strip() and len(value) <= 255]
    if rows and not ids:
        raise ProviderError(capability, "invalid_response")
    return ids


def _json_object(raw: bytes | str, capability: str) -> dict[str, Any]:
    try:
        obj = json.loads(raw)
    except (ValueError, UnicodeError, RecursionError):
        raise ProviderError(capability, "invalid_response") from None
    if not isinstance(obj, dict):
        raise ProviderError(capability, "invalid_response")
    return obj


def _text_result(body: dict, capability: str, chat: bool = True) -> str:
    try:
        text = body["choices"][0]["message"]["content"] if chat else body["text"]
    except (IndexError, KeyError, TypeError):
        raise ProviderError(capability, "invalid_response") from None
    if not isinstance(text, str) or not text.strip():
        raise ProviderError(capability, "invalid_response")
    return text.strip()


def _validate_wav(raw: bytes) -> bytes:
    riff_size = int.from_bytes(raw[4:8], "little")
    data_placeholder = _WAV_PLACEHOLDER_SIZES.get(riff_size)
    if raw[:4] == b"RIFF" and raw[8:12] == b"WAVE" and data_placeholder is not None:
        offset = 12
        while offset + 8 <= len(raw):
            size = int.from_bytes(raw[offset + 4 : offset + 8], "little")
            if raw[offset : offset + 4] == b"data":
                if size == data_placeholder:
                    headers = bytearray(raw[: offset + 8])
                    struct.pack_into("<I", headers, 4, len(raw) - 8)
                    struct.pack_into("<I", headers, offset + 4, len(raw) - len(headers))
                    raw = bytes(headers) + raw[offset + 8 :]
                break
            offset += 8 + size + size % 2
    try:
        with wave.open(io.BytesIO(raw), "rb") as wav:
            frames = wav.getnframes()
            frame_size = wav.getsampwidth() * wav.getnchannels()
            if not frames or wav.getframerate() < 1 or frames * frame_size > len(raw):
                raise ValueError
            if len(wav.readframes(frames)) != frame_size * frames:
                raise ValueError
    except (ValueError, EOFError, struct.error, wave.Error, RuntimeError):
        raise ProviderError("tts", "invalid_response") from None
    return raw


class CloudProviders:
    def __init__(
        self,
        chat: ModelConfig,
        embedding: ModelConfig,
        asr: ModelConfig,
        tts: ModelConfig,
        *,
        client: httpx2.Client | None = None,
    ):
        self.chat = chat
        self.embedding = embedding
        self.asr = asr
        self.tts = tts
        self.client = client if client is not None else httpx2.Client(timeout=_TIMEOUT)

    def close(self) -> None:
        self.client.close()

    def _request(self, capability: str, method: str, url: str, limit: int, **kwargs: Any) -> bytes:
        try:
            with self.client.stream(
                method, url, timeout=_TIMEOUT, follow_redirects=False, **kwargs
            ) as response:
                if not response.is_success:
                    status = response.status_code
                    if status in (401, 403):
                        kind = "auth"
                    elif status == 429:
                        kind = "rate_limit"
                    elif status in (408, 504):
                        kind = "timeout"
                    elif 400 <= status < 500:
                        kind = "configuration"
                    else:
                        kind = "unavailable"
                    raise ProviderError(capability, kind, status)
                body = bytearray()
                for chunk in response.iter_bytes(chunk_size=65536):
                    if len(body) + len(chunk) > limit:
                        raise ProviderError(capability, "invalid_response")
                    body.extend(chunk)
                return bytes(body)
        except httpx2.TimeoutException:
            raise ProviderError(capability, "timeout") from None
        except (httpx2.InvalidURL, httpx2.UnsupportedProtocol, UnicodeError):
            raise ProviderError(capability, "configuration") from None
        except httpx2.HTTPError:
            raise ProviderError(capability, "unavailable") from None

    def _post(
        self,
        capability: str,
        config: ModelConfig,
        path: str,
        limit: int = _JSON_LIMIT,
        **kwargs: Any,
    ) -> bytes:
        if not config.configured:
            raise ProviderError(capability, "configuration")
        try:
            base_url = normalize_base_url(config.base_url)
        except ValueError:
            raise ProviderError(capability, "configuration") from None
        return self._request(
            capability,
            "POST",
            base_url + path,
            limit,
            headers={"Authorization": f"Bearer {config.api_key}"},
            **kwargs,
        )

    def list_models(self, capability: str) -> list[str]:
        config = getattr(self, capability)
        if not config.api_key:
            raise ProviderError(capability, "configuration")
        try:
            base_url = normalize_base_url(config.base_url)
        except ValueError:
            raise ProviderError(capability, "configuration") from None
        base = urlsplit(base_url)
        host = base.hostname or ""
        is_bailian = host.endswith(".maas.aliyuncs.com") or host in {
            "dashscope.aliyuncs.com", "dashscope-intl.aliyuncs.com", "dashscope-us.aliyuncs.com",
        }
        headers = {"Authorization": f"Bearer {config.api_key}"}
        try:
            if is_bailian and base.path in ("/compatible-mode/v1", "/api/v1"):
                url = urlunsplit(base._replace(path="/api/v1/models"))
                ids = self._list_bailian_models(capability, url, headers)
            else:
                raw = self._request(capability, "GET", base_url + "/models", _JSON_LIMIT, headers=headers)
                ids = _model_ids(_json_object(raw, capability).get("data"), capability, "id")
        except ProviderError as error:
            if error.status in (404, 405, 501):
                raise ProviderError(capability, "models_unavailable") from None
            raise
        return sorted(set(ids))

    def _list_bailian_models(self, capability: str, url: str, headers: dict[str, str]) -> list[str]:
        ids = []
        scanned = 0
        for page in range(1, 21):
            raw = self._request(
                capability, "GET", url, _JSON_LIMIT, headers=headers,
                params={"capabilities": _BAILIAN_CAPABILITIES[capability], "page_no": page, "page_size": 100},
            )
            result = _json_object(raw, capability)
            output = result.get("output")
            if result.get("success") is not True or not isinstance(output, dict):
                raise ProviderError(capability, "invalid_response")
            total, rows = output.get("total"), output.get("models")
            if type(total) is not int or total < 0 or not isinstance(rows, list):
                raise ProviderError(capability, "invalid_response")
            ids.extend(_model_ids(rows, capability, "model"))
            scanned += len(rows)
            if scanned >= total:
                return ids
            if not rows:
                break
        raise ProviderError(capability, "invalid_response")

    def embed(self, texts: list[str]) -> list[list[float]]:
        vectors = []
        # text-embedding-v4 accepts up to ten texts per HTTP request.
        for start in range(0, len(texts), 10):
            batch = texts[start : start + 10]
            raw = self._post(
                "embedding",
                self.embedding,
                "/embeddings",
                json={"model": self.embedding.model, "input": batch, "encoding_format": "float"},
            )
            rows = _json_object(raw, "embedding").get("data")
            if not isinstance(rows, list) or len(rows) != len(batch):
                raise ProviderError("embedding", "invalid_response")
            ordered = {}
            for row in rows:
                if not isinstance(row, dict):
                    raise ProviderError("embedding", "invalid_response")
                index, vector = row.get("index"), row.get("embedding")
                if (
                    type(index) is not int
                    or not 0 <= index < len(batch)
                    or index in ordered
                    or not isinstance(vector, list)
                    or not vector
                ):
                    raise ProviderError("embedding", "invalid_response")
                try:
                    if not all(
                        type(x) in (float, int) and math.isfinite(x) for x in vector
                    ) or not any(vector):
                        raise ValueError
                    ordered[index] = [float(x) for x in vector]
                except (ValueError, OverflowError):
                    raise ProviderError("embedding", "invalid_response") from None
            vectors.extend(ordered[i] for i in range(len(batch)))
        if vectors and any(len(v) != len(vectors[0]) for v in vectors):
            raise ProviderError("embedding", "invalid_response")
        return vectors

    def complete(self, system: str, user: str) -> dict[str, Any]:
        raw = self._post(
            "chat",
            self.chat,
            "/chat/completions",
            json={
                "model": self.chat.model,
                "messages": [
                    {"role": "system", "content": system},
                    {"role": "user", "content": user},
                ],
                "response_format": {"type": "json_object"},
            },
        )
        return _json_object(_text_result(_json_object(raw, "chat"), "chat"), "chat")

    def transcribe(self, wav: bytes) -> str:
        protocol = self.asr.protocol or "dashscope_chat"
        if protocol == "dashscope_chat":
            data = "data:audio/wav;base64," + base64.b64encode(wav).decode("ascii")
            audio = {"type": "input_audio", "input_audio": {"data": data}}
            raw = self._post(
                "asr",
                self.asr,
                "/chat/completions",
                json={"model": self.asr.model, "messages": [{"role": "user", "content": [audio]}]},
            )
        elif protocol == "openai_audio":
            raw = self._post(
                "asr",
                self.asr,
                "/audio/transcriptions",
                data={"model": self.asr.model},
                files={"file": ("recording.wav", wav, "audio/wav")},
            )
        else:
            raise ProviderError("asr", "configuration")
        return _text_result(_json_object(raw, "asr"), "asr", chat=protocol == "dashscope_chat")

    def synthesize(self, text: str) -> bytes:
        protocol = self.tts.protocol or "dashscope_tts"
        if protocol == "openai_audio":
            raw = self._post(
                "tts",
                self.tts,
                "/audio/speech",
                _WAV_LIMIT,
                json={
                    "model": self.tts.model,
                    "voice": self.tts.voice or "alloy",
                    "input": text,
                    "response_format": "wav",
                },
            )
        elif protocol == "dashscope_tts":
            raw = self._post(
                "tts",
                self.tts,
                "/services/audio/tts/SpeechSynthesizer",
                json={
                    "model": self.tts.model,
                    "input": {
                        "text": text,
                        "voice": self.tts.voice or "longanhuan_v3.1",
                        "format": "wav",
                        "sample_rate": 24000,
                    },
                },
            )
            try:
                url = _json_object(raw, "tts")["output"]["audio"]["url"]
                if not isinstance(url, str):
                    raise ValueError
                target = urlsplit(url)
                same_origin = target.netloc.lower() == urlsplit(self.tts.base_url).netloc.lower()
                aliyun = (target.hostname or "").endswith(".aliyuncs.com")
                if (
                    target.scheme not in ("http", "https")
                    or target.username is not None
                    or not (same_origin or aliyun)
                ):
                    raise ValueError
                if aliyun:
                    url = urlunsplit(target._replace(scheme="https"))
            except (TypeError, KeyError, ValueError):
                raise ProviderError("tts", "invalid_response") from None
            raw = self._request("tts", "GET", url, _WAV_LIMIT)
        else:
            raise ProviderError("tts", "configuration")
        return _validate_wav(raw)
